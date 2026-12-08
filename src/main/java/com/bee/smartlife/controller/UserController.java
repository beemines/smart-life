package com.bee.smartlife.controller;


import cn.hutool.core.bean.BeanUtil;
import com.bee.smartlife.dto.LoginFormDTO;
import com.bee.smartlife.dto.Result;
import com.bee.smartlife.dto.UserDTO;
import com.bee.smartlife.entity.User;
import com.bee.smartlife.entity.UserInfo;
import com.bee.smartlife.service.IUserInfoService;
import com.bee.smartlife.service.IUserService;
import com.bee.smartlife.utils.UserHolder;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.web.bind.annotation.*;

import jakarta.annotation.Resource;
import jakarta.servlet.http.HttpSession;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.data.redis.core.StringRedisTemplate;
import static com.bee.smartlife.utils.RedisConstants.LOGIN_USER_KEY;

/**
 * <p>
 * 前端控制器
 * </p>
 *
 * @author beemines
 * @since 2021-12-22
 */
@Slf4j
@RestController
@RequestMapping("/user")
public class UserController {

    @Resource
    private IUserService userService;

    @Resource
    private IUserInfoService userInfoService;
    @Resource private StringRedisTemplate redis;
    @Resource private JdbcTemplate jdbc;

    /**
     * 发送手机验证码
     */
    @PostMapping("code")
    public Result sendCode(@RequestParam("phone") String phone, HttpSession session) {
        //发送短信验证码并保存验证码
        return userService.sendCode(phone,session);
    }

    /**
     * 登录功能
     * @param loginForm 登录参数，包含手机号、验证码；或者手机号、密码
     */
    @PostMapping("/login")
    public Result login(@RequestBody LoginFormDTO loginForm, HttpSession session){
        // 实现登录功能
        return userService.login(loginForm,session);
    }

    /**
     * 登出功能
     * @return 无
     */
    @PostMapping("/logout")
    public Result logout(HttpServletRequest request){
        String token=request.getHeader("authorization");
        if(token!=null && !token.isBlank()) redis.delete(LOGIN_USER_KEY+token);
        UserHolder.removeUser();
        return Result.ok();
    }

    @GetMapping("/me")
    public Result me(){
        //获取当前登录的用户并返回
        UserDTO user = UserHolder.getUser();
        return Result.ok(user);
    }

    @GetMapping("/info/{id}")
    public Result info(@PathVariable("id") Long userId){
        // 查询详情（新注册用户可能尚未在 tb_user_info 落行，需兜底返回实时关注/粉丝统计）
        UserInfo info = userInfoService.getById(userId);
        if (info == null) {
            info = new UserInfo();
            info.setUserId(userId);
            info.setFans(0);
            info.setFollowee(0);
        }
        Long realFollowee = jdbc.queryForObject(
                "SELECT COUNT(DISTINCT follow_user_id) FROM tb_follow WHERE user_id = ?", Long.class, userId);
        Long realFans = jdbc.queryForObject(
                "SELECT COUNT(DISTINCT user_id) FROM tb_follow WHERE follow_user_id = ?", Long.class, userId);
        int baseFans = info.getFans() == null ? 0 : info.getFans();
        info.setFollowee(realFollowee == null ? 0 : realFollowee.intValue());
        info.setFans(baseFans + (realFans == null ? 0 : realFans.intValue()));
        info.setCreateTime(null);
        info.setUpdateTime(null);
        // 返回
        return Result.ok(info);
    }

    @GetMapping("/{id}")
    public Result queryUserById(@PathVariable("id") Long userId){
        // 查询详情
        User user = userService.getById(userId);
        if (user == null) {
            return Result.ok();
        }
        UserDTO userDTO = BeanUtil.copyProperties(user, UserDTO.class);
        // 返回
        return Result.ok(userDTO);
    }

    @PostMapping("/sign")
    public Result sign(){
        return userService.sign();
    }

    @PostMapping("/sign/count")
    public Result signCount(){
        return userService.signCount();
    }
}
